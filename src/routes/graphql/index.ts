import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { createGqlResponseSchema, gqlResponseSchema } from './schemas.js';
import {
  graphql,
  GraphQLSchema,
  GraphQLObjectType,
  GraphQLString,
  GraphQLFloat,
  GraphQLInt,
  GraphQLBoolean,
  GraphQLList,
  GraphQLNonNull,
  GraphQLEnumType,
  GraphQLInputObjectType,
  parse,
  validate,
  execute,
  GraphQLResolveInfo,
} from 'graphql';
import { UUIDType } from './types/uuid.js';
import depthLimit from 'graphql-depth-limit';
import DataLoader from 'dataloader';
import { parseResolveInfo, ResolveTree } from 'graphql-parse-resolve-info';

const plugin: FastifyPluginAsyncTypebox = async (fastify) => {
  const { prisma } = fastify;

  function parseFieldsFromInfo(info: GraphQLResolveInfo): {
    hasUserSubscribedTo: boolean;
    hasSubscribedToUser: boolean;
  } {
    const parsedInfo = parseResolveInfo(info) as ResolveTree;

    let hasUserSubscribedTo = false;
    let hasSubscribedToUser = false;

    if (parsedInfo && parsedInfo.fieldsByTypeName) {
      const userFields = parsedInfo.fieldsByTypeName.User;
      if (userFields) {
        if ('userSubscribedTo' in userFields) {
          hasUserSubscribedTo = true;
        }
        if ('subscribedToUser' in userFields) {
          hasSubscribedToUser = true;
        }
      }
    }

    return { hasUserSubscribedTo, hasSubscribedToUser };
  }

  function createLoaders() {
    const userLoader = new DataLoader(async (ids: readonly string[]) => {
      const users = await prisma.user.findMany({
        where: {
          id: {
            in: [...ids],
          },
        },
      });

      const userMap = new Map(users.map((user) => [user.id, user]));
      return ids.map((id) => userMap.get(id) || null);
    });

    const postLoader = new DataLoader(async (authorIds: readonly string[]) => {
      const posts = await prisma.post.findMany({
        where: {
          authorId: {
            in: [...authorIds],
          },
        },
      });

      const postsByAuthor = new Map<string, any[]>();
      for (const authorId of authorIds) {
        postsByAuthor.set(authorId, []);
      }

      for (const post of posts) {
        const authorPosts = postsByAuthor.get(post.authorId) || [];
        authorPosts.push(post);
        postsByAuthor.set(post.authorId, authorPosts);
      }

      return authorIds.map((authorId) => postsByAuthor.get(authorId) || []);
    });

    const profileLoader = new DataLoader(async (userIds: readonly string[]) => {
      const profiles = await prisma.profile.findMany({
        where: {
          userId: {
            in: [...userIds],
          },
        },
      });

      const profileMap = new Map(profiles.map((profile) => [profile.userId, profile]));
      return userIds.map((userId) => profileMap.get(userId) || null);
    });

    const memberTypeLoader = new DataLoader(async (ids: readonly string[]) => {
      const memberTypes = await prisma.memberType.findMany({
        where: {
          id: {
            in: [...ids],
          },
        },
      });

      const memberTypeMap = new Map(memberTypes.map((mt) => [mt.id, mt]));
      return ids.map((id) => memberTypeMap.get(id) || null);
    });

    const userSubscribedToLoader = new DataLoader(async (userIds: readonly string[]) => {
      const users = await prisma.user.findMany({
        where: {
          id: {
            in: [...userIds],
          },
        },
        include: {
          userSubscribedTo: {
            include: {
              author: true,
            },
          },
        },
      });

      const usersMap = new Map(users.map((user) => [user.id, user]));
      return userIds.map((userId) => {
        const user = usersMap.get(userId) as any;
        return user ? user.userSubscribedTo.map((sub: any) => sub.author) : [];
      });
    });

    const subscribedToUserLoader = new DataLoader(async (userIds: readonly string[]) => {
      const users = await prisma.user.findMany({
        where: {
          id: {
            in: [...userIds],
          },
        },
        include: {
          subscribedToUser: {
            include: {
              subscriber: true,
            },
          },
        },
      });

      const usersMap = new Map(users.map((user) => [user.id, user]));
      return userIds.map((userId) => {
        const user = usersMap.get(userId) as any;
        return user ? user.subscribedToUser.map((sub: any) => sub.subscriber) : [];
      });
    });

    return {
      userLoader,
      postLoader,
      profileLoader,
      memberTypeLoader,
      userSubscribedToLoader,
      subscribedToUserLoader,
    };
  }
  const MemberTypeIdEnum = new GraphQLEnumType({
    name: 'MemberTypeId',
    values: {
      BASIC: { value: 'BASIC' },
      BUSINESS: { value: 'BUSINESS' },
    },
  });

  const MemberType = new GraphQLObjectType({
    name: 'MemberType',
    fields: () => ({
      id: { type: new GraphQLNonNull(MemberTypeIdEnum) },
      discount: { type: new GraphQLNonNull(GraphQLFloat) },
      postsLimitPerMonth: { type: new GraphQLNonNull(GraphQLInt) },
    }),
  });

  const Post = new GraphQLObjectType({
    name: 'Post',
    fields: () => ({
      id: { type: new GraphQLNonNull(UUIDType) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      content: { type: new GraphQLNonNull(GraphQLString) },
    }),
  });

  const Profile = new GraphQLObjectType({
    name: 'Profile',
    fields: () => ({
      id: { type: new GraphQLNonNull(UUIDType) },
      isMale: { type: new GraphQLNonNull(GraphQLBoolean) },
      yearOfBirth: { type: new GraphQLNonNull(GraphQLInt) },
      memberType: {
        type: new GraphQLNonNull(MemberType),
        resolve: async (parent, _args, context) => {
          return context.loaders.memberTypeLoader.load(parent.memberTypeId);
        },
      },
    }),
  });

  const User: GraphQLObjectType = new GraphQLObjectType({
    name: 'User',
    fields: () => ({
      id: { type: new GraphQLNonNull(UUIDType) },
      name: { type: new GraphQLNonNull(GraphQLString) },
      balance: { type: new GraphQLNonNull(GraphQLFloat) },
      profile: {
        type: Profile,
        resolve: async (parent, _args, context) => {
          return context.loaders.profileLoader.load(parent.id);
        },
      },
      posts: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(Post))),
        resolve: async (parent, _args, context) => {
          return context.loaders.postLoader.load(parent.id);
        },
      },
      userSubscribedTo: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(User))),
        resolve: async (parent, _args, context) => {
          return context.loaders.userSubscribedToLoader.load(parent.id);
        },
      },
      subscribedToUser: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(User))),
        resolve: async (parent, _args, context) => {
          return context.loaders.subscribedToUserLoader.load(parent.id);
        },
      },
    }),
  });

  const CreateUserInput = new GraphQLInputObjectType({
    name: 'CreateUserInput',
    fields: {
      name: { type: new GraphQLNonNull(GraphQLString) },
      balance: { type: new GraphQLNonNull(GraphQLFloat) },
    },
  });

  const ChangeUserInput = new GraphQLInputObjectType({
    name: 'ChangeUserInput',
    fields: {
      name: { type: GraphQLString },
      balance: { type: GraphQLFloat },
    },
  });

  const CreatePostInput = new GraphQLInputObjectType({
    name: 'CreatePostInput',
    fields: {
      title: { type: new GraphQLNonNull(GraphQLString) },
      content: { type: new GraphQLNonNull(GraphQLString) },
      authorId: { type: new GraphQLNonNull(UUIDType) },
    },
  });

  const ChangePostInput = new GraphQLInputObjectType({
    name: 'ChangePostInput',
    fields: {
      title: { type: GraphQLString },
      content: { type: GraphQLString },
    },
  });

  const CreateProfileInput = new GraphQLInputObjectType({
    name: 'CreateProfileInput',
    fields: {
      isMale: { type: new GraphQLNonNull(GraphQLBoolean) },
      yearOfBirth: { type: new GraphQLNonNull(GraphQLInt) },
      userId: { type: new GraphQLNonNull(UUIDType) },
      memberTypeId: { type: new GraphQLNonNull(MemberTypeIdEnum) },
    },
  });

  const ChangeProfileInput = new GraphQLInputObjectType({
    name: 'ChangeProfileInput',
    fields: {
      isMale: { type: GraphQLBoolean },
      yearOfBirth: { type: GraphQLInt },
      memberTypeId: { type: MemberTypeIdEnum },
    },
  });

  const RootQueryType = new GraphQLObjectType({
    name: 'RootQueryType',
    fields: {
      memberTypes: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(MemberType))),
        resolve: async () => {
          return prisma.memberType.findMany();
        },
      },
      memberType: {
        type: MemberType,
        args: {
          id: { type: new GraphQLNonNull(MemberTypeIdEnum) },
        },
        resolve: async (_, { id }) => {
          return prisma.memberType.findUnique({
            where: { id },
          });
        },
      },
      users: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(User))),
        resolve: async (_parent, _args, context, info) => {
          const { hasUserSubscribedTo, hasSubscribedToUser } = parseFieldsFromInfo(info);

          const include: any = {};
          if (hasUserSubscribedTo) {
            include.userSubscribedTo = {
              include: {
                author: true,
              },
            };
          }
          if (hasSubscribedToUser) {
            include.subscribedToUser = {
              include: {
                subscriber: true,
              },
            };
          }

          const users = await prisma.user.findMany({
            include: Object.keys(include).length > 0 ? include : undefined,
          });

          for (const user of users) {
 
            if (hasUserSubscribedTo && (user as any).userSubscribedTo) {
              const authors = (user as any).userSubscribedTo.map((sub: any) => sub.author);
              context.loaders.userSubscribedToLoader.prime(user.id, authors);
              for (const author of authors) {
                context.loaders.userLoader.prime(author.id, author);
              }
            }
            if (hasSubscribedToUser && (user as any).subscribedToUser) {
              const subscribers = (user as any).subscribedToUser.map((sub: any) => sub.subscriber);
              context.loaders.subscribedToUserLoader.prime(user.id, subscribers);
              for (const subscriber of subscribers) {
                context.loaders.userLoader.prime(subscriber.id, subscriber);
              }
            }
          }

          return users;
        },
      },
      user: {
        type: User,
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_parent, { id }, context) => {
          return context.loaders.userLoader.load(id);
        },
      },
      posts: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(Post))),
        resolve: async () => {
          return prisma.post.findMany();
        },
      },
      post: {
        type: Post,
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { id }) => {
          return prisma.post.findUnique({
            where: { id },
          });
        },
      },
      profiles: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(Profile))),
        resolve: async () => {
          return prisma.profile.findMany();
        },
      },
      profile: {
        type: Profile,
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { id }) => {
          return prisma.profile.findUnique({
            where: { id },
          });
        },
      },
    },
  });

  const Mutations = new GraphQLObjectType({
    name: 'Mutations',
    fields: {
      createUser: {
        type: new GraphQLNonNull(User),
        args: {
          dto: { type: new GraphQLNonNull(CreateUserInput) },
        },
        resolve: async (_, { dto }) => {
          return prisma.user.create({
            data: dto,
          });
        },
      },
      createProfile: {
        type: new GraphQLNonNull(Profile),
        args: {
          dto: { type: new GraphQLNonNull(CreateProfileInput) },
        },
        resolve: async (_, { dto }) => {
          return prisma.profile.create({
            data: dto,
          });
        },
      },
      createPost: {
        type: new GraphQLNonNull(Post),
        args: {
          dto: { type: new GraphQLNonNull(CreatePostInput) },
        },
        resolve: async (_, { dto }) => {
          return prisma.post.create({
            data: dto,
          });
        },
      },
      changeUser: {
        type: new GraphQLNonNull(User),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
          dto: { type: new GraphQLNonNull(ChangeUserInput) },
        },
        resolve: async (_, { id, dto }) => {
          return prisma.user.update({
            where: { id },
            data: dto,
          });
        },
      },
      changeProfile: {
        type: new GraphQLNonNull(Profile),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
          dto: { type: new GraphQLNonNull(ChangeProfileInput) },
        },
        resolve: async (_, { id, dto }) => {
          return prisma.profile.update({
            where: { id },
            data: dto,
          });
        },
      },
      changePost: {
        type: new GraphQLNonNull(Post),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
          dto: { type: new GraphQLNonNull(ChangePostInput) },
        },
        resolve: async (_, { id, dto }) => {
          return prisma.post.update({
            where: { id },
            data: dto,
          });
        },
      },
      deleteUser: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { id }) => {
          await prisma.user.delete({
            where: { id },
          });
          return id;
        },
      },
      deleteProfile: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { id }) => {
          await prisma.profile.delete({
            where: { id },
          });
          return id;
        },
      },
      deletePost: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          id: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { id }) => {
          await prisma.post.delete({
            where: { id },
          });
          return id;
        },
      },
      subscribeTo: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          userId: { type: new GraphQLNonNull(UUIDType) },
          authorId: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { userId, authorId }) => {
          await prisma.subscribersOnAuthors.create({
            data: {
              subscriberId: userId,
              authorId: authorId,
            },
          });
          return `${userId} subscribed to ${authorId}`;
        },
      },
      unsubscribeFrom: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          userId: { type: new GraphQLNonNull(UUIDType) },
          authorId: { type: new GraphQLNonNull(UUIDType) },
        },
        resolve: async (_, { userId, authorId }) => {
          await prisma.subscribersOnAuthors.delete({
            where: {
              subscriberId_authorId: {
                subscriberId: userId,
                authorId: authorId,
              },
            },
          });
          return `${userId} unsubscribed from ${authorId}`;
        },
      },
    },
  });

  const schema = new GraphQLSchema({
    query: RootQueryType,
    mutation: Mutations,
  });

  fastify.route({
    url: '/',
    method: 'POST',
    schema: {
      ...createGqlResponseSchema,
      response: {
        200: gqlResponseSchema,
      },
    },
    async handler(req) {
      const { query, variables } = req.body;
      const loaders = createLoaders();
      const context = { prisma, loaders };

      try {
        const documentAST = parse(query);
        const validationErrors = validate(schema, documentAST, [depthLimit(5)]);

        if (validationErrors.length > 0) {
          return {
            errors: validationErrors,
          };
        }
        const result = await execute({
          schema,
          document: documentAST,
          variableValues: variables,
          contextValue: context,
        });

        return result;
      } catch (error) {
        return {
          errors: [error],
        };
      }
    },
  });
};

export default plugin;
